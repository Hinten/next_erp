'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Button, Group, Stack, Text } from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { mlSizeChartSyncRequestSchema } from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { consoleApi, errorMessage, type Proposal } from '@/lib/erp-mcp/console';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  useMercadoLivreClient,
  type MercadoLivreChartValidationError,
} from '@/lib/mercado-livre/client';

const sendSchema = mlSizeChartSyncRequestSchema
  .extend({
    integracaoId: z.string().min(1),
    tabMediId: z.string().min(1),
    reviewedSellerId: z.number().int().positive(),
  })
  .refine((v) => !v.chart.id || Boolean(v.reviewedBaseline));

/** The backend refuses with this code before it calls Mercado Livre. A bare 403 proves nothing. */
const LOGIN_REQUIRED = 'ML_LOGIN_RECENTE_NECESSARIO';

function cellError(error: MercadoLivreChartValidationError) {
  const row =
    error.rowIndex != null ? 'Linha ' + (error.rowIndex + 1) : (error.rowMainValue ?? 'Guia');
  return [row, error.attributeIds.join(', '), error.message ?? error.code]
    .filter(Boolean)
    .join(' · ');
}

/** The human browser is the sole caller of Mercado Livre. Never retry a possibly landed write. */
export function SendChart({
  proposal: p,
  onResult,
}: {
  proposal: Proposal;
  onResult: (next: Proposal) => void;
}) {
  const ml = useMercadoLivreClient();
  const { allowed } = usePermission(PERM.integracao.write);
  const [confirm, setConfirm] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<string | null>(null);
  /** The reason of a refusal that sent nothing, so the same approval can still be sent. */
  const [refused, setRefused] = useState<string | null>(null);
  const parsed = sendSchema.safeParse(p.send);
  const send = parsed.data;
  const tabMediId = send?.tabMediId ?? p.preview.tabMediId;
  const canSend = Boolean(send && ml && allowed && p.status === 'sending' && !lastAttempt);
  const receipt = useMutation({
    mutationFn: () => consoleApi.sent(p, 'unconfirmed', (lastAttempt ?? p.comment)?.slice(0, 1000)),
    onSuccess: onResult,
    retry: false,
  });
  async function sendOnce() {
    if (!send || !ml || !canSend) return;
    setRefused(null);
    let result: 'applied' | 'validation' | 'unconfirmed' = 'unconfirmed';
    let comment: string | undefined;
    try {
      const response = await ml.sizeChartSync(send);
      if (response.operationId !== send.operationId || response.chartIndex !== send.chartIndex) {
        comment = 'O recibo não corresponde à guia aprovada.';
      } else if (response.status === 'validation' || response.validationErrors.length > 0) {
        result = 'validation';
        comment =
          response.validationErrors.map(cellError).join('\n') || 'A guia precisa de ajustes.';
      } else if (response.status === 'completed') {
        result = 'applied';
      }
    } catch (error) {
      if (error instanceof MercadoLivreClientHttpError) {
        if (error.code === LOGIN_REQUIRED) {
          setRefused(error.message);
          return;
        }
        comment =
          error.status === 409
            ? 'A guia mudou ou já há um envio em andamento. Confira o histórico em Medidas.'
            : error.message;
      } else if (error instanceof MercadoLivreClientNetworkError) {
        comment =
          'O Mercado Livre pode ter recebido a guia. Verifique a operação em Medidas antes de tentar novamente.';
      } else throw error;
    }
    setLastAttempt(comment ?? 'Confira o recibo em Medidas antes de repetir a operação.');
    setConfirm(false);
    onResult(await consoleApi.sent(p, result, comment?.slice(0, 1000)));
  }
  return (
    <Alert
      color="orange"
      title={
        p.status === 'sending'
          ? 'Envio ao Mercado Livre'
          : p.status === 'validation'
            ? 'Confira as células recusadas'
            : p.status === 'conflict'
              ? 'Guia alterada durante a revisão'
              : 'Envio sem confirmação'
      }
    >
      <Stack gap="xs">
        <Text size="sm">
          {lastAttempt ??
            (canSend
              ? (refused ??
                'A revisão foi aprovada. Confirme o envio desta guia à conta indicada abaixo.')
              : 'Confira o resultado na tabela de medidas. Algumas linhas podem ter sido aceitas pelo Mercado Livre.')}
        </Text>
        <Group>
          {canSend && (
            <Button onClick={() => setConfirm(true)}>Enviar guia ao Mercado Livre</Button>
          )}
          {allowed && (lastAttempt || p.status === 'unconfirmed') && (
            <Button variant="default" loading={receipt.isPending} onClick={() => receipt.mutate()}>
              Consultar recibo sem reenviar
            </Button>
          )}
          {typeof tabMediId === 'string' && (
            <Anchor component={Link} href={`/medidas/${encodeURIComponent(tabMediId)}`}>
              Abrir tabela de medidas
            </Anchor>
          )}
        </Group>
        {receipt.isError && (
          <Text c="red" size="sm">
            {errorMessage(receipt.error)}
          </Text>
        )}
        {send && confirm && (
          <ConfirmAction
            recent
            title="Confirmar envio ao Mercado Livre"
            confirm="Enviar agora"
            onConfirm={sendOnce}
            onClose={() => setConfirm(false)}
          >
            <Text size="sm">
              A guia {send.chart.nome} será enviada à conta {send.integracaoId} (vendedor{' '}
              {send.reviewedSellerId}) com {send.chart.rows?.length ?? 0} linhas. As alterações
              podem aparecer nas ofertas vinculadas.
            </Text>
          </ConfirmAction>
        )}
      </Stack>
    </Alert>
  );
}
