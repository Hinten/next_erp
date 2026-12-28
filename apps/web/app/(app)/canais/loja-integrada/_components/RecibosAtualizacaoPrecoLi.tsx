'use client';

/**
 * The receipts of "Atualizar preços na loja" in `/canais/loja-integrada`'s
 * action rail, under the button that asks for them: one card per conta asked
 * this session, the newest first (`useAtualizarPrecosLiAction`).
 *
 * ⚠️ A receipt, never a progress card. The route answers only that a reconcile
 * run was QUEUED; which prices that run sends — if any — is decided later by the
 * queue, from the functions codebase's own valve, canary and change guard, and
 * is visible only in the backend's logs. So the card says what was asked and
 * what the backend answered, with the run's id to find it, and says plainly that
 * the outcome does not show here. It never spins and never says "done".
 *
 * Collapsed, the rail is an icon strip: a receipt is not a job in progress, so
 * nothing is counted there.
 */
import { Badge, Group, Stack, Text } from '@mantine/core';

import { JobCardShell } from '@/components/contaJobs/JobCardShell';
import { ROTULO_ATUALIZAR_PRECOS_LI } from '@/lib/loja-integrada/atualizacaoPreco';
import type { ReciboAtualizacaoPrecoLi } from './useAtualizarPrecosLiAction';

/** Under every receipt: where the outcome is NOT. */
export const NOTA_RESULTADO_ATUALIZACAO_PRECO_LI =
  'O resultado não aparece aqui: a fila decide depois, um preço de cada vez, o que envia desta ' +
  'conta. Para conferir, procure a execução abaixo nos registros do backend.';

/** The time the answer arrived, on the operator's own clock. */
export function horaDoRecibo(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function RecibosAtualizacaoPrecoLi({
  collapsed,
  recibos,
  onDispensar,
}: {
  collapsed: boolean;
  recibos: readonly ReciboAtualizacaoPrecoLi[];
  onDispensar: (contaId: string) => void;
}) {
  if (collapsed || recibos.length === 0) return null;
  return (
    <Stack gap="xs" role="region" aria-label="Atualizações de preços pedidas">
      {recibos.map((recibo) => (
        <CartaoReciboAtualizacaoPrecoLi
          key={recibo.conta.id}
          recibo={recibo}
          onDispensar={() => onDispensar(recibo.conta.id)}
        />
      ))}
    </Stack>
  );
}

function CartaoReciboAtualizacaoPrecoLi({
  recibo,
  onDispensar,
}: {
  recibo: ReciboAtualizacaoPrecoLi;
  onDispensar: () => void;
}) {
  const { resposta } = recibo;
  return (
    <JobCardShell
      conta={recibo.conta}
      flowLabel={ROTULO_ATUALIZAR_PRECOS_LI}
      running={false}
      // Nothing runs on this card: its X only hides it.
      encerrado
      onDismiss={onDispensar}
    >
      <Stack gap={6}>
        <Group gap={4}>
          <Badge size="sm" color="blue" variant="light">
            Na fila
          </Badge>
          {resposta.permitirBaixar ? (
            <Badge size="sm" color="orange" variant="light">
              Pode baixar preços
            </Badge>
          ) : (
            <Badge size="sm" color="gray" variant="light">
              Não baixa preços
            </Badge>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          Pedida às {horaDoRecibo(recibo.recebidoEmMs)}
        </Text>
        <Text size="xs">{resposta.mensagem}</Text>
        <Text size="xs" c="dimmed">
          {NOTA_RESULTADO_ATUALIZACAO_PRECO_LI}
        </Text>
        <Text size="xs" ff="monospace" style={{ wordBreak: 'break-all' }}>
          {resposta.execucaoId}
        </Text>
      </Stack>
    </JobCardShell>
  );
}
