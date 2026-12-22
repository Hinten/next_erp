'use client';

import { Alert, Badge, Card, Group, SimpleGrid, Stack, Text } from '@mantine/core';
import { format, money } from '@delfrance/core/money';
import { microsToDate } from '@delfrance/core/datetime';
import {
  CANAL_AUDITORIA_DEVOLUCAO_LABELS,
  STATUS_AUDITORIA_DEVOLUCAO,
  STATUS_AUDITORIA_DEVOLUCAO_LABELS,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO_LABELS,
  VEREDITO_TARIFAS_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO_LABELS,
  type AuditoriaDevolucao,
  type StatusAuditoriaDevolucao,
  type ValorAuditoriaDevolucao,
  type VereditoReputacaoDevolucao,
  type VereditoTarifasDevolucao,
} from '@delfrance/schemas';
import { rotuloMotivoAuditoria } from '@/lib/devolucao/auditoriaMarketplace';

/**
 * The verdict of one "Auditar devolução no marketplace" audit, as the dialog
 * (right after the devolução is saved) and the Incidentes panel (on the origin
 * pedido) both show it: a Tarifas card and a Reputação card.
 *
 * ⚠️ Displays only. Every verdict, amount and reason comes from the channel
 * backend; nothing here re-derives one (#1369). `desconhecido` is shown as
 * "não foi possível verificar" with its reason — never as "nenhuma" — and an
 * amount is rendered from integer centavos, never summed here.
 */

const COR_TARIFAS: Record<VereditoTarifasDevolucao, string> = {
  cobradas: 'red',
  nenhuma: 'green',
  pendente: 'yellow',
  desconhecido: 'gray',
};

const COR_REPUTACAO: Record<VereditoReputacaoDevolucao, string> = {
  afetada: 'red',
  naoAfetada: 'green',
  emRisco: 'orange',
  pendente: 'yellow',
  desconhecido: 'gray',
};

const COR_STATUS: Record<StatusAuditoriaDevolucao, string> = {
  pendente: 'yellow',
  concluida: 'green',
  indisponivel: 'gray',
  expirada: 'gray',
};

export function formatarCentavos(centavos: number): string {
  return format(money(centavos));
}

export function formatarMicrosAuditoria(us: number | null): string {
  return us === null ? '—' : microsToDate(us).toLocaleString('pt-BR');
}

function ListaDeValores({
  titulo,
  itens,
}: {
  titulo: string;
  itens: readonly ValorAuditoriaDevolucao[];
}) {
  if (itens.length === 0) return null;
  return (
    <Stack gap={2}>
      <Text size="xs" fw={600}>
        {titulo}
      </Text>
      {itens.map((item, i) => (
        <Group key={`${item.fonte}-${item.codigo}-${String(i)}`} justify="space-between" gap="xs">
          {/* The provider's own label, verbatim; its token when it sent none. */}
          <Text size="xs">{item.descricao ?? item.codigo}</Text>
          <Text size="xs" fw={500}>
            {formatarCentavos(item.valorCentavos)}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

function CartaoTarifas({ tarifas }: { tarifas: AuditoriaDevolucao['tarifas'] }) {
  return (
    <Card withBorder padding="sm" data-testid="auditoria-tarifas">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <Text fw={600} size="sm">
            Tarifas
          </Text>
          <Badge color={COR_TARIFAS[tarifas.veredito]} variant="light">
            {VEREDITO_TARIFAS_DEVOLUCAO_LABELS[tarifas.veredito]}
          </Badge>
        </Group>
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.cobradas && (
          <Text size="sm">
            Total cobrado: <strong>{formatarCentavos(tarifas.totalCentavos)}</strong>
          </Text>
        )}
        <ListaDeValores titulo="Cobranças" itens={tarifas.itens} />
        <ListaDeValores titulo="Tarifas estornadas" itens={tarifas.estornadas} />
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.pendente && (
          <Text size="xs" c="dimmed">
            O marketplace ainda não fechou as tarifas desta devolução.
          </Text>
        )}
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.desconhecido && tarifas.motivo && (
          <Text size="xs" c="dimmed">
            {rotuloMotivoAuditoria(tarifas.motivo)}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

function CartaoReputacao({ reputacao }: { reputacao: AuditoriaDevolucao['reputacao'] }) {
  return (
    <Card withBorder padding="sm" data-testid="auditoria-reputacao">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <Text fw={600} size="sm">
            Reputação
          </Text>
          <Badge color={COR_REPUTACAO[reputacao.veredito]} variant="light">
            {VEREDITO_REPUTACAO_DEVOLUCAO_LABELS[reputacao.veredito]}
          </Badge>
        </Group>
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco && (
          <Text size="sm">
            {reputacao.prazoUs === null
              ? 'Ainda é possível agir no marketplace para proteger a reputação.'
              : `Prazo para agir no marketplace: ${formatarMicrosAuditoria(reputacao.prazoUs)}.`}
          </Text>
        )}
        {reputacao.detalhes.length > 0 && (
          <Stack gap={2}>
            {reputacao.detalhes.map((d, i) => (
              <Text key={`${d.codigo}-${String(i)}`} size="xs">
                {d.valorBruto === null ? d.codigo : `${d.codigo}: ${d.valorBruto}`}
              </Text>
            ))}
          </Stack>
        )}
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.pendente && (
          <Text size="xs" c="dimmed">
            O marketplace ainda não decidiu se esta devolução conta contra a reputação.
          </Text>
        )}
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido && reputacao.motivo && (
          <Text size="xs" c="dimmed">
            {rotuloMotivoAuditoria(reputacao.motivo)}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

export function AuditoriaDevolucaoResumo({ auditoria }: { auditoria: AuditoriaDevolucao }) {
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <Text size="sm" c="dimmed">
          {CANAL_AUDITORIA_DEVOLUCAO_LABELS[auditoria.canal]}
        </Text>
        <Badge color={COR_STATUS[auditoria.status]} variant="outline">
          {STATUS_AUDITORIA_DEVOLUCAO_LABELS[auditoria.status]}
        </Badge>
      </Group>
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.indisponivel && (
        <Alert color="gray" title="Auditoria indisponível">
          {auditoria.motivoIndisponivel === null
            ? 'O marketplace não pôde ser consultado.'
            : rotuloMotivoAuditoria(auditoria.motivoIndisponivel)}
        </Alert>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <CartaoTarifas tarifas={auditoria.tarifas} />
        <CartaoReputacao reputacao={auditoria.reputacao} />
      </SimpleGrid>
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.pendente &&
        auditoria.motivoIndisponivel !== null && (
          <Alert color="yellow" title="Última consulta falhou">
            {rotuloMotivoAuditoria(auditoria.motivoIndisponivel)} O resultado abaixo é o da última
            consulta bem-sucedida.
          </Alert>
        )}
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.pendente && (
        <Text size="sm" c="dimmed">
          O sistema vai reconferir automaticamente.
        </Text>
      )}
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.expirada && (
        <Text size="sm" c="dimmed">
          O prazo de reconferência automática terminou; o último resultado lido fica registrado.
        </Text>
      )}
    </Stack>
  );
}
