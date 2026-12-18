'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Group, Stack, Table, Text, Title } from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { valuesEqual } from '@delfrance/core';
import {
  isEligibleUptin,
  mlUptinPreview,
  mlUptinSend,
  UPTIN_APPROVAL_TTL_MS,
  UPTIN_CONFIRMATION,
} from '@delfrance/schemas/mercado-livre';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { consoleApi, errorMessage, formatTime, type Proposal } from '@/lib/erp-mcp/console';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  useMercadoLivreClient,
} from '@/lib/mercado-livre/client';
import { ProposalData } from './Preview';

export const uptinPlan = z.object({
  uptin: mlUptinPreview,
  conta: z.string(),
  motivo: z.string(),
  situacao: z.string().nullish(),
  destinos: z.array(z.object({ id: z.string(), itemId: z.string() })).nullish(),
});
type Plan = z.infer<typeof uptinPlan>;
export function eligible(plan: Plan | undefined, p: Proposal) {
  return (
    !!plan &&
    isEligibleUptin(plan.uptin) &&
    p.blocked.length === 0 &&
    p.confirmations.includes(UPTIN_CONFIRMATION)
  );
}

const eligibility = {
  elegivel: 'Elegível',
  bloqueado: 'Bloqueado',
  pendente: 'Em andamento',
  concluida: 'Concluída',
};

export function UptinDetails({ proposal: p, plan }: { proposal: Proposal; plan: Plan }) {
  const { uptin, conta, motivo, destinos, situacao } = plan;
  const byVariation = new Map(destinos?.map((d) => [d.id, d.itemId]));
  const extraBlocks = uptin.bloqueios.filter((b) => !p.blocked.includes(b));
  return (
    <Stack gap="sm">
      <Group>
        <Badge variant="outline">Prévia · {eligibility[uptin.estado]}</Badge>
        <Text size="sm">Status original no Mercado Livre · {uptin.status || 'Não informado'}</Text>
      </Group>
      <div>
        <Text fw={600}>
          {conta} · Vendedor {uptin.sellerId}
        </Text>
        <Text size="sm">
          Conta {uptin.integracaoId} · Produto {uptin.produtoId} · Vínculo {uptin.linkDocId}
        </Text>
      </div>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
        Motivo da migração · {motivo}
      </Text>
      {extraBlocks.length > 0 && (
        <Alert color="red" title="Impedimentos da migração">
          {extraBlocks.map((block, i) => (
            <Text size="sm" key={i}>
              {block}
            </Text>
          ))}
        </Alert>
      )}
      {p.status === 'applied' ? (
        <Alert color="teal" title="Migração concluída">
          {situacao || 'Os novos anúncios estão vinculados às variações do produto.'}
        </Alert>
      ) : situacao ? (
        <Text size="sm" fw={600}>
          {situacao}
        </Text>
      ) : null}
      {uptin.variacoes.length > 0 && (
        <>
          <Title order={5}>Variações do anúncio original ({uptin.variacoes.length})</Title>
          <Table.ScrollContainer minWidth={510}>
            <Table striped withTableBorder>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Variação ML</Table.Th>
                  <Table.Th>SKU</Table.Th>
                  <Table.Th>Produto ERP</Table.Th>
                  <Table.Th>Vínculo</Table.Th>
                  <Table.Th>Novo anúncio</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {uptin.variacoes.map((v) => (
                  <Table.Tr key={v.id}>
                    <Table.Td>{v.id}</Table.Td>
                    <Table.Td>{v.sku || 'Sem SKU'}</Table.Td>
                    <Table.Td>{v.produtoId}</Table.Td>
                    <Table.Td>{v.linkDocId}</Table.Td>
                    <Table.Td>{byVariation.get(v.id) ?? '—'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </>
      )}
      <ProposalData proposal={p} />
    </Stack>
  );
}

/** Only the approved revision can start a migration. Recovery reads the ERP's
 * receipt, even when the browser never received the original HTTP response. */
export function StartUptin({
  proposal: p,
  plan,
  onResult,
}: {
  proposal: Proposal;
  plan: Plan;
  onResult: (next: Proposal) => void;
}) {
  const ml = useMercadoLivreClient();
  const [confirm, setConfirm] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const started = useRef(false);
  const send = mlUptinSend.safeParse(p.send).data;
  const recovery = attempted || send?.consumed || p.status === 'unconfirmed';
  const expiresAt = p.updatedAt + UPTIN_APPROVAL_TTL_MS;
  const [expired, setExpired] = useState(() => Date.now() > expiresAt);
  useEffect(() => {
    if (recovery || expired) return;
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.max(0, expiresAt - Date.now() + 1),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt, recovery, expired]);
  const canStart =
    p.status === 'sending' &&
    !recovery &&
    !expired &&
    eligible(plan, p) &&
    send?.attempt === p.id &&
    send.erro == null &&
    valuesEqual(plan.uptin, send.uptin);
  const receipt = useMutation({
    mutationFn: (comment?: string) => consoleApi.sent(p, 'unconfirmed', comment),
    onSuccess: (next) => onResult(next),
    retry: false,
  });
  const { integracaoId, produtoId, linkDocId, sellerId, itemId, variacoes } = plan.uptin;

  async function start() {
    if (!canStart || !ml || started.current) return;
    // A background tab can resume after the confirmation dialog expired.
    if (Date.now() > expiresAt) {
      setExpired(true);
      return;
    }
    started.current = true;
    let comment: string | undefined;
    try {
      await ml.migrarAnuncio({
        integracaoId,
        produtoId,
        linkDocId,
        acao: 'iniciar',
        mcp: { id: p.id, revision: p.revision },
      });
    } catch (error) {
      if (error instanceof MercadoLivreClientHttpError) comment = error.message.slice(0, 1000);
      else if (error instanceof MercadoLivreClientNetworkError)
        comment =
          'A resposta da migração não chegou. Consulte o recibo antes de qualquer nova solicitação.';
      else throw error;
    } finally {
      setAttempted(true);
    }
    // A 202 only acknowledges dispatch. Only a matching server receipt can
    // mark this proposal as applied and supply the new item IDs.
    receipt.mutate(comment);
  }

  return (
    <Alert
      color="orange"
      title={recovery ? 'Acompanhar migração UPtin' : 'Confirmação no Mercado Livre'}
    >
      <Stack gap="sm" align="flex-start">
        {recovery ? (
          <>
            <Text size="sm">
              Consulte o recibo no ERP para verificar se os novos anúncios já foram vinculados. Essa
              consulta não inicia outra migração.
            </Text>
            <Button
              variant="default"
              loading={receipt.isPending}
              onClick={() => receipt.mutate(undefined)}
            >
              Consultar recibo da migração
            </Button>
          </>
        ) : expired ? (
          <Text size="sm">
            A aprovação expirou. Confira o anúncio e solicite uma nova proposta para migrá-lo.
          </Text>
        ) : canStart && ml ? (
          <>
            <Text size="sm">
              A versão foi aprovada. Confirme a migração deste anúncio até {formatTime(expiresAt)}.
            </Text>
            <Button color="red" onClick={() => setConfirm(true)}>
              Iniciar migração UPtin
            </Button>
          </>
        ) : (
          <Text size="sm">
            Não foi possível confirmar a conta e os dados aprovados. Atualize a página e confira a
            proposta.
          </Text>
        )}
        {receipt.isError && (
          <Text c="red" size="sm">
            {errorMessage(receipt.error)}
          </Text>
        )}
        {canStart && confirm && (
          <ConfirmAction
            recent
            destructive
            title="Migrar para User Products (UPtin)?"
            confirm="Confirmar migração"
            onClose={() => setConfirm(false)}
            onConfirm={start}
          >
            <Text fw={600}>
              {itemId} · {plan.conta} · Vendedor {sellerId}
            </Text>
            <Text size="sm">
              Versão {p.revision} · Produto {produtoId} · {variacoes.length}{' '}
              {variacoes.length === 1 ? 'variação' : 'variações'}
            </Text>
            <Text size="sm">{UPTIN_CONFIRMATION} Essa ação não pode ser desfeita pelo ERP.</Text>
          </ConfirmAction>
        )}
      </Stack>
    </Alert>
  );
}
